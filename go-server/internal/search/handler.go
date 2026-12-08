package search

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"photo-loka/internal/albums"
	"photo-loka/internal/collections"
)

// RegisterRoutes registers search routes on the given router group.
func RegisterRoutes(rg *gin.RouterGroup) {
	rg.GET("/getTimeline", getTimeline)
	rg.POST("/search", search)
	rg.GET("/getItemInfo", getItemInfo)
	rg.GET("/getGpsCoordinates", getGpsCoordinates)
	rg.GET("/searchForExistingAlbums", searchForExistingAlbums)
	rg.POST("/searchByGpsCoordinates", searchByGpsCoordinates)
	rg.GET("/getTrashedItems", getTrashedItems)
	rg.GET("/getSearchSuggestions", getSearchSuggestions)
}

// getTimeline returns the items for the 12 months ending on the required
// "date" query param (YYYY-MM-DD), grouped by day. The window is
// (date - 1 year, date].
func getTimeline(c *gin.Context) {
	cidStr := c.Query("collection_id")
	if cidStr == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "collection_id is required", "code": "VALIDATION_ERROR"},
		})
		return
	}
	cid, err := strconv.ParseInt(cidStr, 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "Invalid collection_id", "code": "VALIDATION_ERROR"},
		})
		return
	}
	collectionID := &cid

	const dateLayout = "2006-01-02"
	date, err := time.Parse(dateLayout, c.Query("date"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "date is required in YYYY-MM-DD format", "code": "VALIDATION_ERROR"},
		})
		return
	}

	dateRange := &DateRange{
		AfterDate: date.AddDate(-1, 0, 0).Format(dateLayout),
		UntilDate: date.Format(dateLayout),
	}

	results, err := RunSearch(collectionID, "", false, true, "", dateRange)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	c.JSON(http.StatusOK, results)
}

// searchRequest is the request body for the search endpoint.
type searchRequest struct {
	CollectionID *int64 `json:"collection_id"`
	SearchText   string `json:"searchText"`
	// Limit > 0 asks for a preview instead: { total, items } with the match
	// count and the first Limit items, newest first (see PreviewSearch).
	Limit int `json:"limit"`
}

// maxPreviewLimit caps a preview's items.
const maxPreviewLimit = 200

// search runs a full-text search query.
func search(c *gin.Context) {
	var req searchRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "Invalid request body: " + err.Error(), "code": "VALIDATION_ERROR"},
		})
		return
	}

	if req.SearchText == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "searchText is required", "code": "VALIDATION_ERROR"},
		})
		return
	}

	if req.Limit < 0 || req.Limit > maxPreviewLimit {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": fmt.Sprintf("limit must be between 1 and %d", maxPreviewLimit), "code": "VALIDATION_ERROR"},
		})
		return
	}

	var results interface{}
	var err error
	if req.Limit > 0 {
		results, err = PreviewSearch(req.CollectionID, req.SearchText, req.Limit)
	} else {
		results, err = RunSearch(req.CollectionID, req.SearchText, false, true, "", nil)
	}
	if errors.Is(err, ErrMLUnavailable) {
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"error": gin.H{"message": err.Error(), "code": "ML_UNAVAILABLE"},
		})
		return
	}
	if errors.Is(err, ErrMLFailed) {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "ML_ERROR"},
		})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	c.JSON(http.StatusOK, results)
}

// getItemInfo returns full metadata for a single item.
func getItemInfo(c *gin.Context) {
	uuid := c.Query("uuid")
	if uuid == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "uuid query parameter is required", "code": "VALIDATION_ERROR"},
		})
		return
	}

	info, err := GetItemInfo(uuid)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	if info == nil {
		c.JSON(http.StatusNotFound, gin.H{
			"error": gin.H{"message": "Item not found", "code": "NOT_FOUND"},
		})
		return
	}

	c.JSON(http.StatusOK, info)
}

// getGpsCoordinates returns rounded GPS coordinates for map display.
func getGpsCoordinates(c *gin.Context) {
	var collectionID *int64
	if cidStr := c.Query("collection_id"); cidStr != "" {
		cid, err := strconv.ParseInt(cidStr, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error": gin.H{"message": "Invalid collection_id", "code": "VALIDATION_ERROR"},
			})
			return
		}
		collectionID = &cid
	}

	results, err := GetGpsCoordinates(collectionID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	c.JSON(http.StatusOK, results)
}

// searchForExistingAlbums searches for existing albums by name.
func searchForExistingAlbums(c *gin.Context) {
	searchStr := c.Query("searchStr")
	if searchStr == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "searchStr query parameter is required", "code": "VALIDATION_ERROR"},
		})
		return
	}

	var collectionID *int64
	if cidStr := c.Query("collection_id"); cidStr != "" {
		cid, err := strconv.ParseInt(cidStr, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error": gin.H{"message": "Invalid collection_id", "code": "VALIDATION_ERROR"},
			})
			return
		}
		collectionID = &cid
	}

	// Get placeholder text from the collection if collection_id is provided
	var placeholder *string
	if collectionID != nil {
		col, err := collections.Get(*collectionID)
		if err == nil && col != nil && col.PlaceholderAlbumText != nil {
			placeholder = col.PlaceholderAlbumText
		}
	}

	results, err := albums.SearchForExisting(searchStr, collectionID, placeholder)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	if results == nil {
		results = []albums.AlbumSearchResult{}
	}

	c.JSON(http.StatusOK, results)
}

// searchByGpsRequest is the request body for GPS-based search.
type searchByGpsRequest struct {
	CollectionID *int64 `json:"collection_id"`
	Bounds       struct {
		SW struct {
			Lat float64 `json:"lat"`
			Lng float64 `json:"lng"`
		} `json:"sw"`
		NE struct {
			Lat float64 `json:"lat"`
			Lng float64 `json:"lng"`
		} `json:"ne"`
	} `json:"bounds"`
}

// searchByGpsCoordinates searches for items within GPS bounding box.
func searchByGpsCoordinates(c *gin.Context) {
	var req searchByGpsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "Invalid request body: " + err.Error(), "code": "VALIDATION_ERROR"},
		})
		return
	}

	results, err := SearchByGps(
		req.CollectionID,
		req.Bounds.SW.Lat, req.Bounds.SW.Lng,
		req.Bounds.NE.Lat, req.Bounds.NE.Lng,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	c.JSON(http.StatusOK, results)
}

// getTrashedItems returns all trashed items for a collection.
func getTrashedItems(c *gin.Context) {
	var collectionID *int64
	if cidStr := c.Query("collection_id"); cidStr != "" {
		cid, err := strconv.ParseInt(cidStr, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error": gin.H{"message": "Invalid collection_id", "code": "VALIDATION_ERROR"},
			})
			return
		}
		collectionID = &cid
	}

	results, err := RunSearch(collectionID, "", true, true, "", nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	c.JSON(http.StatusOK, results)
}

// getSearchSuggestions returns the people and places for the search box's
// suggestions panel. GET /getSearchSuggestions?collection_id=N (no
// collection_id: across all collections, as for a frame that shows them all).
func getSearchSuggestions(c *gin.Context) {
	var collectionID *int64
	if cidStr := c.Query("collection_id"); cidStr != "" {
		cid, err := strconv.ParseInt(cidStr, 10, 64)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{
				"error": gin.H{"message": "Invalid collection_id", "code": "VALIDATION_ERROR"},
			})
			return
		}
		collectionID = &cid
	}

	suggestions, err := GetSuggestions(collectionID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
		})
		return
	}

	c.JSON(http.StatusOK, suggestions)
}
